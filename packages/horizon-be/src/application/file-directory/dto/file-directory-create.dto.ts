import { Contains, IsOptional, IsInt, Length, Validate } from 'class-validator';
import { Transform } from 'class-transformer';
import { clean_file_dir_name } from '@app/core/helpers/validators';
import { FileDirNameValidator } from './file-directory-name-validator';

export class FileDirectoryCreateDto {
    @IsInt()
    account_id: number;

    // Leading and trailing spaces are trimmed before the name is checked (#527)
    @Transform(({ value }) => clean_file_dir_name(value))
    @Length(1, 100)
    @Validate(FileDirNameValidator)
    name: string;

    @Contains('')
    type: string;

    @IsOptional()
    @Contains('')
    web_file_type?: string;

    @IsOptional()
    @IsInt()
    parent_id?: number;
}
